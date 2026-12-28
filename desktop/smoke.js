// Goes through the built application as a person would: key, model, spark, ideas, bank, chat, frames, restart. The model
// is a fake on this computer. `node smoke.js <folder>` also leaves a picture of every screen there.
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { launch, newProfile, pagesOf, relaunched, startWindow, until } = require("./driver");
const { TEST_OPENROUTER_KEY, reply } = require("../tests/helpers/fakeOpenRouter");

const shots = process.argv[2] ? path.resolve(process.argv[2]) : "";
const say = (text) => process.stdout.write(`${text}\n`);
const model = (id, name, prompt, completion, extra = {}) => ({
  id, name, context_length: 128000, pricing: { prompt, completion }, supported_parameters: ["tools"], architecture: { input_modalities: ["text", "image"], output_modalities: ["text"] }, ...extra
});
const IDEAS = [
  { title: "Библиотека запахов", pitch: "Банки с запахами города, которые можно взять домой на неделю и вернуть с запиской.", first_step: "Собрать три банки: дождь, пекарня, метро", tags: ["город"] },
  { title: "Карта тишины", pitch: "Где в районе тихо и в какие часы: по отметкам соседей.", first_step: "Обойти двор вечером и отметить три точки" }
];
const said = (value) => ({ status: 200, body: { model: "test/strong", choices: [{ finish_reason: "stop", message: { role: "assistant", content: JSON.stringify(value) } }], usage: { total_tokens: 700, cost: 0.0012 } } });
const PROGRAMS = { ideas: ["Журнал посылок", "Полка находок", "Ключи соседям"].map((title) => ({ title, problem: "Посылки оставляют у консьержа, и никто не знает, чья где лежит.", audience: "жильцы одного дома", input: "номер квартиры и отметка", output: "кто и когда забрал", mvp: ["Список посылок", "Поиск по квартире", "Отметка о выдаче"], stack: "одна страница HTML", effort: "2–3 вечера, если знаешь основы", validation: "неделя у одного консьержа", limitations: "работает на одном компьютере", monetization: "гипотеза: небольшой взнос дома" })) };
const PLAN = { input: "Номер квартиры", processing: "Поиск по списку", output: "Строка с датой и именем", tasks: ["Сверстать список", "Добавить поиск", "Сохранять отметки"], acceptance: ["Посылка находится по номеру", "Отметка не пропадает после перезапуска"], demo: "Показать консьержу за две минуты" };
const TOOL = { kind: "html", code: "<!DOCTYPE html>\n<html lang=\"ru\"><body><h1>Журнал посылок</h1></body></html>", instructions: "Открой файл в браузере и введи номер квартиры.", examples: [{ input: "12", output: "Анна, 3 мая" }, { input: "99", output: "посылок нет" }], validation: "Пустой номер не принимается." };
const showIdeas = () => ({ status: 200, body: { choices: [{ message: { role: "assistant", content: "", tool_calls: [{ id: "call_1", type: "function", function: { name: "ideas_present", arguments: JSON.stringify({ intro: "Вот что вышло из этой искры.", ideas: IDEAS }) } }] } }], usage: { total_tokens: 900, cost: 0.0021 } } });

// What a shutdown of Windows leaves in the data folder: a note of who writes there, whose number belongs to another
// living program by now (here to this check).
function leaveClaim(profile) {
  const claim = path.join(profile, "data", "chat.json.writer-lock");

  fs.mkdirSync(claim, { recursive: true });
  fs.writeFileSync(path.join(claim, `owner-${process.pid}-old.json`), JSON.stringify({ version: 1, pid: process.pid, host: os.hostname(), token: "old" }));
  return profile;
}

async function main() {
  let window = await startWindow({ profile: leaveClaim(newProfile()) });
  // A process without a window, which nobody else would end after a failure.
  let hidden = null;
  const { or, profile } = window;
  const shot = async (name) => (shots ? window.screenshot(path.join(shots, `${name}.png`)) : null);

  if (shots) fs.mkdirSync(shots, { recursive: true });
  or.models = () => ({ status: 200, body: { data: [
    model("openai/gpt-4o-mini", "OpenAI: GPT-4o-mini", "0.00000015", "0.0000006"),
    model("test/strong", "Test: Strong", "0.000003", "0.000015"),
    model("test/free", "Test: Free", "0", "0"),
    model("test/plain", "Test: Plain", "0.0000001", "0.0000001", { supported_parameters: [], architecture: { input_modalities: ["text"], output_modalities: ["text"] } })
  ] } });

  try {
    await window.until("document.querySelector('.slot')", "искра при запуске");
    assert.equal(await window.run("return typeof require + typeof process"), "undefinedundefined", "у страницы нет Node");
    assert.deepEqual(await window.run("return Object.keys(window.spark).sort()"), ["call", "onEvent"]);
    assert.equal(await window.run("return fetch('https://openrouter.ai/').then(() => 'сеть', () => 'нет сети')"), "нет сети");
    window.problems.length = 0;
    say("окно: искра на месте, у страницы нет ни Node, ни сети");

    await window.press("Модель не подключена");
    await window.type("input[type=password]", TEST_OPENROUTER_KEY);
    await window.press("Проверить и сохранить");
    await window.until(`document.body.innerText.includes("••••${TEST_OPENROUTER_KEY.slice(-4)}")`, "ключ сохранён");
    assert.ok(!(await window.run("return document.documentElement.outerHTML")).includes(TEST_OPENROUTER_KEY), "ключа нет в окне");
    assert.ok(!fs.readFileSync(path.join(profile, "data", "key.bin")).includes(TEST_OPENROUTER_KEY), "ключ зашифрован");
    await window.until("document.querySelectorAll('.model-list li').length === 3", "список моделей");
    await window.run("[...document.querySelectorAll('.model-list li')].find((row) => row.innerText.includes('Strong')).querySelector('.button.small:last-child').click()");
    await window.until("document.querySelector('#status').innerText.includes('Strong')", "модель выбрана");
    await shot("settings");
    // While the other list is on its way, the rows of the chat are not offered for speech.
    let arrived;
    or.speechModels = () => new Promise((resolve) => { arrived = () => resolve({ status: 200, body: { data: [{ id: "test/ear", name: "Test: Ear" }] } }); });
    await window.press("речь", "#screen-settings");
    assert.equal(await window.run("return document.querySelectorAll('.model-list li').length"), 0);
    await until(() => arrived, "запрос списка для речи");
    arrived();
    await window.until("document.querySelector('.model-list').innerText.includes('Test: Ear')", "модели речи");
    await window.press("чат и идеи", "#screen-settings");
    await window.until("document.querySelectorAll('.model-list li').length === 3", "снова модели чата");
    say("настройки: ключ проверен и зашифрован, модель выбрана");

    await window.press("Искра", "#tabs");
    await window.press("Поменять");
    or.chat = showIdeas;
    await window.type("input[placeholder*=кофейня]", "двор");
    await window.press("Придумать идеи");
    await window.until("document.querySelector('.idea-rows') && seen(document.querySelector('.idea-rows'))", "идеи");
    assert.equal(or.chatRequests()[0].body.model, "test/strong");
    await window.run("document.querySelector('.answer').scrollIntoView()");
    await shot("spark");
    // The question is answered after its spark has left the screen, and the model has failed: the reason is told.
    or.chat = () => ({ status: 402, body: { error: { message: "no credits" } }, delayMs: 400 });
    await window.press("Одну, но глубоко");
    await window.press("Случайная искра");
    await window.until("document.querySelector('.toasts .problem')", "причина сбоя видна");
    assert.ok(!(await window.text(".toasts")).includes("в чате"), "наброска в чате нет, туда не посылают");
    or.chat = showIdeas;
    await window.press("Придумать идеи");
    await window.until("document.querySelector('.idea-rows') && seen(document.querySelector('.idea-rows'))", "идеи снова");
    await window.press("Сохранить", ".idea-rows");
    await window.until("document.querySelector('.idea-rows').innerText.includes('Сохранено')", "идея в банке");
    say("искра: идеи пришли карточками, одна сохранена");

    or.chat = () => reply("**Сильная сторона:** её хочется показать.\n\n- Начни с трёх банок\n- Спроси соседей\n\n<img src=x onerror=alert(1)>");
    await window.press("Банк идей", "#tabs");
    // A draft of an own idea survives a look at another screen.
    await window.press("Записать свою идею");
    await window.type(".bank-detail textarea", "Черновик, который жалко потерять");
    await window.press("Чат", "#tabs");
    await window.press("Банк идей", "#tabs");
    await window.press("Напоминания", "#tabs");
    await window.press("Банк идей", "#tabs");
    assert.equal(await window.run("return document.querySelector('.bank-detail textarea').value"), "Черновик, который жалко потерять");
    await window.press("Библиотека запахов", ".bank-list");
    await window.press("Улучшить", ".bank-detail");
    await window.until("document.querySelector('.bank-detail .prose')", "ответ в банке");
    assert.equal(await window.run("return document.querySelectorAll('.prose img').length"), 0, "разметка из ответа не ожила");
    await shot("bank");
    say("банк: идея открыта и улучшена, чужая разметка осталась текстом");

    await window.press("Чат", "#tabs");
    await window.run("const files = new DataTransfer(); files.items.add(new File(['молоко и хлеб'], 'список.txt', { type: 'text/plain' })); document.querySelector('.chat').dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: files }));");
    await window.until("document.querySelector('.composer textarea').value.includes('Файл «список.txt»:\\nмолоко и хлеб')", "текст файла в поле");
    await window.type(".composer textarea", "С чего начать?");
    await window.press("Отправить");
    await window.until("document.querySelectorAll('.message').length >= 6 && !document.querySelector('.waiting')", "ответ в чате");
    await shot("chat");
    or.chat = () => ({ ...reply("поздно"), delayMs: 3000 });
    await window.type(".composer textarea", "Передумал");
    await window.press("Отправить");
    await window.press("Отменить", ".messages");
    await window.until("!document.querySelector('.waiting') && document.querySelector('.composer textarea').value === 'Передумал'", "отмена вернула текст");
    say("чат: ответ пришёл, отмена освободила окно и вернула текст");

    or.chat = () => reply("На картинке жёлтая звезда.");
    await window.type(".composer textarea", "Что здесь?");
    await window.run("const canvas = document.createElement('canvas'); canvas.width = 3000; canvas.height = 1200; const pen = canvas.getContext('2d'); pen.fillStyle = '#1b1a2e'; pen.fillRect(0, 0, 3000, 1200); pen.fillStyle = '#ffc233'; pen.fillRect(1300, 400, 400, 400); const blob = await new Promise((done) => canvas.toBlob(done)); const files = new DataTransfer(); files.items.add(new File([blob], 'фото.png', { type: 'image/png' })); document.querySelector('.chat').dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: files }));");
    await window.until("document.querySelector('.attached canvas')?.width === 2048", "картинка приложена и уменьшена");
    await shot("picture");
    await window.press("Отправить");
    await window.until("document.querySelector('.message.user canvas') && document.querySelector('.messages').innerText.includes('жёлтая звезда')", "ответ о картинке");
    assert.match(or.chatRequests().at(-1).body.messages.at(-1).content[1].image_url.url, /^data:image\/png;base64,/);

    await window.press("Снимок области");
    const overlay = await window.openPage("shot.html");
    await overlay.until("document.querySelector('#screen').width === 800", "экран показан");
    await overlay.until("innerWidth === screen.width && innerHeight === screen.height", "снимок закрывает весь экран");
    const release = await overlay.drag([200, 150], [500, 350]);
    if (shots) await overlay.screenshot(path.join(shots, "shot.png"));
    // The window closes in answer to the release, so nothing answers it.
    release().catch(() => {});
    await window.until("document.querySelector('.attached canvas')", "снимок приложен к сообщению");
    assert.ok(await window.run("const { width } = document.querySelector('.attached canvas'); return width > 50 && width < 400"), "взята только обведённая часть");
    await window.press("Убрать", ".attached");
    say("картинки: файл уменьшен и разобран, снимок области приложен, ничего не ушло само");

    assert.equal(await window.run("return navigator.mediaDevices.getUserMedia({ audio: true }).then(() => 'слышит', (error) => error.name)"), "NotAllowedError", "без кнопки микрофон закрыт");
    await window.press("Продиктовать");
    await window.until("document.querySelector('#screen-chat .mic-clock')?.textContent === '0:01'", "идёт запись");
    await shot("mic");
    assert.equal(await window.run("return navigator.mediaDevices.getUserMedia({ video: true }).then(() => 'видит', (error) => error.name)"), "NotAllowedError", "камера закрыта всегда");
    await window.press("Готово", ".mic");
    await window.until("document.querySelector('.composer textarea').value.includes('привет из голосового')", "речь стала текстом");
    assert.ok(Buffer.from(or.sttRequests()[0].body.input_audio.data, "base64").subarray(0, 4).equals(Buffer.from("RIFF")));
    await window.type(".composer textarea", "");
    say("микрофон: открывается только кнопкой, речь попадает в поле и не отправляется");

    await window.press("Лаборатория", "#tabs");
    or.chat = () => said(PROGRAMS);
    await window.type("#screen-lab textarea", "Посылки в подъезде теряются. Знаю основы HTML, есть выходные.");
    await window.press("Придумать 3 программы");
    await window.until("document.querySelectorAll('.lab-idea').length === 3", "три программы");
    await shot("lab-ideas");
    await window.press("Взять в работу");
    or.chat = () => said(PLAN);
    await window.press("Составить план");
    await window.until("document.querySelector('#screen-lab').innerText.includes('1. Сверстать список')", "план");
    or.chat = () => said(TOOL);
    await window.press("Сделать: страница HTML");
    await window.until("document.querySelector('#screen-lab .card')", "инструмент");
    await window.press("Сохранить файл");
    await until(() => fs.existsSync(window.file), "файл инструмента");
    assert.equal(fs.readFileSync(window.file, "utf8"), TOOL.code);
    fs.rmSync(window.file);
    await shot("lab-project");
    await window.press("Сравнить промпты");
    or.chat = ({ body }) => said(body.messages[0].content.includes("абзацем") ? "Синяя кружка на триста миллилитров." : "Кружка: не боится кипятка, помещается в подстаканник, приятный синий цвет.");
    await window.run("const fields = [...document.querySelectorAll('#screen-lab input[type=text], #screen-lab textarea')].filter((node) => node.checkVisibility()); ['Описание кружки', 'Кружка, синяя, 300 мл', 'Опиши одним абзацем', 'Назови три преимущества'].forEach((text, at) => { fields[at].value = text; });");
    await window.press("Сравнить: 2 запроса");
    await window.until("document.querySelectorAll('#screen-lab .pair .card').length === 2", "сравнение");
    await shot("lab-compare");
    await window.press("Уроки");
    await window.press("Начать");
    await window.type("#screen-lab .code-input", "7");
    await window.press("Проверить", "#screen-lab");
    await window.until("document.querySelector('#screen-lab').innerText.includes('Пока нет')", "неверный ответ объяснён");
    await shot("lab-lesson");
    say("лаборатория: программа, план, файл, сравнение и урок");

    await window.press("Рамки и вкус", "#tabs");
    // Typed and clicked at once: neither may be lost.
    await window.run("const field = document.querySelector('#screen-profile input'); field.focus(); field.value = 'Python, рисую'; field.dispatchEvent(new Event('change', { bubbles: true })); [...document.querySelectorAll('#screen-profile .chip')].find((node) => node.innerText.startsWith('Windows')).click();");
    await window.until("document.querySelector('.toasts').innerText.includes('Рамки сохранены')", "рамки");
    const { frame } = await window.run("return (await window.spark.call('profile.get')).value");
    assert.deepEqual([frame.skills, frame.platform], ["Python, рисую", "windows"]);
    await shot("profile");
    await window.press("Искра", "#tabs");
    await window.press("Челлендж дня");
    await window.until("document.querySelector('.task').innerText.includes('Задание')", "челлендж");
    await shot("challenge");

    await window.press("Напоминания", "#tabs");
    await window.type("#screen-reminders input[type=text]", "Проверить банки");
    await window.press("Напомнить", "#screen-reminders");
    await window.until("document.querySelector('.reminders').innerText.includes('Проверить банки')", "напоминание");
    await window.press("Включить", "#screen-reminders");
    await window.until("document.querySelector('#screen-reminders').innerText.includes('Следующая')", "искра дня");
    await shot("reminders");
    say("напоминания: поставлено, искра дня включена");

    await window.run("return window.spark.call('app.quick')");
    const quick = await window.openPage("quick.html");
    await quick.until("document.querySelector('.quick-values')", "искра в быстром окне");
    await quick.type("textarea", "Полка для обмена комнатными растениями в подъезде. Можно начать с одной полки.");
    if (shots) await quick.screenshot(path.join(shots, "quick.png"));
    assert.ok(await quick.run("return innerHeight") < 240, "без ответа окно низкое");
    await quick.press("Записать в банк");
    await quick.until("document.querySelector('textarea').value === ''", "мысль записана");
    await quick.type("textarea", "Во дворе решили сделать общую полку. ".repeat(8));
    or.chat = () => reply("Во дворе будет общая полка.");
    await quick.press("Сократить");
    await quick.until("document.querySelector('.answer').innerText.includes('будет общая полка')", "текст сокращён");
    if (shots) await quick.screenshot(path.join(shots, "quick-text.png"));
    assert.equal(or.chatRequests().at(-1).body.messages.length, 2, "разговор с этим текстом не уходит");
    await quick.type("textarea", "двор зимой");
    or.chat = showIdeas;
    await quick.press("Придумать идеи");
    await quick.until("document.querySelector('.idea-rows')", "ответ в быстром окне");
    if (shots) await quick.screenshot(path.join(shots, "quick-answer.png"));
    // Enter runs a command here too, and the main window learns about the new character.
    const asked = or.chatRequests().length;
    await quick.type("textarea", "/style классика");
    await quick.run("document.querySelector('textarea').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))");
    await window.until("document.querySelector('#screen-chat select').selectedOptions[0].text.toLowerCase().includes('классик')", "характер в главном окне");
    assert.equal(or.chatRequests().length, asked, "команда не стала темой для модели");
    await quick.type("textarea", "/style идеи");
    await quick.press("Спросить");
    await window.until("document.querySelector('#screen-chat select').selectedOptions[0].text.toLowerCase().includes('иде')", "характер вернулся");
    await quick.type("textarea", "двор летом");
    await quick.press("Придумать идеи");
    await quick.until("document.querySelector('.idea-rows')", "идеи в быстром окне");
    or.chat = () => reply("Развил: теперь это клуб запахов.");
    await quick.press("/evolve");
    await window.until("document.querySelector('#screen-chat').innerText.includes('клуб запахов')", "команда из быстрого окна дошла до чата");
    assert.deepEqual(quick.problems, []);
    await window.press("Банк идей", "#tabs");
    await window.until("document.querySelector('.bank-list').innerText.includes('Полка для обмена')", "мысль видна в главном окне");
    say("быстрое окно: мысль записана и видна в главном");

    await window.press("Настройки", "#tabs");
    await window.press("Сохранить всё в файл");
    await until(() => fs.existsSync(window.file), "файл выгрузки");
    const saved = JSON.parse(fs.readFileSync(window.file, "utf8"));
    assert.equal(saved.ideaBank["1"].length, 2);
    assert.ok(!JSON.stringify(saved).includes(TEST_OPENROUTER_KEY));
    saved.ideaBank["777"] = [{ title: "Идея из бота", pitch: "Приехала из выгрузки бота вместе с кодом.", status: "exploring", tags: [], saved: "2026-11-01" }];
    fs.writeFileSync(window.file, JSON.stringify(saved));
    await window.press("Добавить из файла");
    await window.until("document.querySelector('#dialog').open && document.querySelector('#dialog').innerText.includes('добавлю 1, уже есть 2')", "предпросмотр");
    await shot("import");
    await window.press("Добавить", "#dialog");
    await window.until("document.querySelector('.bank-list').textContent.includes('Идея из бота')", "идея добавлена");
    say("файлы: выгрузка без ключа, из неё добавилось только новое");
    await window.press("Настройки", "#tabs");
    await window.press("светлая");
    await window.until("getComputedStyle(document.body).backgroundColor === 'rgb(251, 247, 239)'", "светлая тема");
    await window.run("document.querySelector('#screen-settings').scrollTop = 1e6");
    await shot("settings-light");
    await window.press("Чат", "#tabs");
    await shot("chat-light");
    await window.press("Искра", "#tabs");
    await window.press("Случайная искра");
    await shot("spark-light");
    assert.deepEqual(window.problems, [], "в консоли окна нет ошибок");
    assert.equal(await window.quit(), 0);

    window = await startWindow({ profile, or });
    await window.until("document.querySelector('#status').innerText.includes('Strong')", "модель после перезапуска");
    await window.press("Банк идей", "#tabs");
    await window.press("Библиотека запахов", ".bank-list");
    // A sketch instead of an answer is not in the talk on the disk, yet it does not vanish from the chat.
    or.chat = () => ({ status: 402, body: { error: { message: "no credits" } } });
    await window.press("Чат", "#tabs");
    await window.type(".composer textarea", "/idea кофейня на колёсах");
    await window.press("Отправить");
    await window.until("document.querySelector('#screen-chat').innerText.includes('набросок без AI')", "набросок в чате");
    for (const name of ["Искра", "Чат", "Искра", "Чат"]) await window.press(name, "#tabs");
    assert.match(await window.text("#screen-chat .message"), /кофейня на колёсах[^]*набросок без AI/);
    assert.deepEqual(window.problems, []);
    say("перезапуск: ключ, модель и банк на месте");

    // The quick window has been opened and hidden: closing the main one must still end the program.
    await window.run("await window.spark.call('settings.update', { closeToTray: false }); await window.spark.call('app.quick')");
    await window.openPage("quick.html");
    await window.run("await window.spark.call('app.quick'); window.close()").catch(() => {});
    assert.equal(await Promise.race([window.exited, window.wait(5000).then(() => "работает")]), 0, "крестик без трея завершает программу");
    say("крестик: без трея приложение закрывается целиком");

    const running = hidden = launch({ profile, args: ["--autostart", `--openrouter-url=${or.baseUrl}`] });

    await pagesOf(profile);
    await window.wait(1500);
    assert.deepEqual(await pagesOf(profile), [], "при запуске вместе с Windows окна нет");
    await launch({ profile, second: true, args: ["--autostart"] }).exited;
    assert.deepEqual(await pagesOf(profile), [], "повторный автозапуск ничего не открывает");
    await launch({ profile, second: true }).exited;
    window = await startWindow({ profile, or, running });
    hidden = null;
    await window.until("document.querySelector('.slot')", "окно открылось из трея");
    assert.deepEqual(window.problems, []);
    say("автозапуск: приложение ждёт в трее, второй запуск открывает окно");

    const erase = () => window.run("window.spark.call('app.erase', { sure: 'удалить' })").catch(() => {});

    window = await startWindow({ profile, or, running: await relaunched(profile, erase) });
    await window.until("document.querySelector('#status').innerText.includes('Модель не подключена')", "окно открылось заново");
    assert.equal(await window.run("return (await window.spark.call('bank.list', {})).value.ideas.length"), 0);
    say("удаление данных: приложение открылось заново и пустым");
  } catch (error) {
    // The window may be gone: the first error is the one to tell about.
    await shot("failure").catch(() => {});
    throw error;
  } finally {
    // Whatever goes wrong here must not hide the first error.
    const tidy = (work) => work().catch((error) => process.stderr.write(`Уборка: ${error.message}\n`));

    if (hidden) {
      hidden.child.kill();
      await tidy(() => hidden.exited);
    }
    await tidy(window.quit);
    await tidy(window.clean);
  }
}

main().then(() => say("Готово: приложение прошло весь путь."), (error) => {
  process.stderr.write(`${error.stack}\n`);
  process.exit(1);
});
