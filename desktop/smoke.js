// Goes through the built application as a person would: key, model, spark, ideas, bank, chat, frames, restart. The model
// is a fake on this computer. `node smoke.js <folder>` also leaves a picture of every screen there.
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { startWindow } = require("./driver");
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
const showIdeas = () => ({ status: 200, body: { choices: [{ message: { role: "assistant", content: "", tool_calls: [{ id: "call_1", type: "function", function: { name: "ideas_present", arguments: JSON.stringify({ intro: "Вот что вышло из этой искры.", ideas: IDEAS }) } }] } }], usage: { total_tokens: 900, cost: 0.0021 } } });

async function main() {
  let window = await startWindow();
  const { or, profile } = window;
  const shot = (name) => (shots ? window.screenshot(path.join(shots, `${name}.png`)) : null);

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
    await window.press("Сохранить", ".idea-rows");
    await window.until("document.querySelector('.idea-rows').innerText.includes('Сохранено')", "идея в банке");
    say("искра: идеи пришли карточками, одна сохранена");

    or.chat = () => reply("**Сильная сторона:** её хочется показать.\n\n- Начни с трёх банок\n- Спроси соседей\n\n<img src=x onerror=alert(1)>");
    await window.press("Банк идей", "#tabs");
    await window.press("Библиотека запахов", ".bank-list");
    await window.press("Улучшить", ".bank-detail");
    await window.until("document.querySelector('.bank-detail .prose')", "ответ в банке");
    assert.equal(await window.run("return document.querySelectorAll('.prose img').length"), 0, "разметка из ответа не ожила");
    await shot("bank");
    say("банк: идея открыта и улучшена, чужая разметка осталась текстом");

    await window.press("Чат", "#tabs");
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

    await window.press("Рамки и вкус", "#tabs");
    await window.press("Windows", "#screen-profile");
    await window.until("document.querySelector('.toasts').innerText.includes('Рамки сохранены')", "рамки");
    await shot("profile");
    await window.press("Искра", "#tabs");
    await window.press("Челлендж дня");
    await window.until("document.querySelector('.task').innerText.includes('Задание')", "челлендж");
    await shot("challenge");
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
    assert.deepEqual(window.problems, []);
    say("перезапуск: ключ, модель и банк на месте");
  } catch (error) {
    await shot("failure");
    throw error;
  } finally {
    await window.quit();
    await window.clean();
  }
}

main().then(() => say("Готово: приложение прошло весь путь."), (error) => {
  process.stderr.write(`${error.stack}\n`);
  process.exit(1);
});
