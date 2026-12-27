const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { loadFresh } = require("../helpers/freshModules");

const KEY = "sk-test-not-a-real-key-000000";

test("настройки объектом: проверяются как окружение, меняются на ходу, ключ скрыт из лога", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aibot-core-"));
  const config = loadFresh("config");
  const warnings = [];

  try {
    config.configure({ MEMORY_FILE: path.join(dir, "chat.json"), OPENROUTER_API_KEY: KEY, OPENROUTER_MODEL: "a/first", LOG_LEVEL: "silent", MAX_REPLY_PARTS: "много" }, (line) => warnings.push(line));

    assert.equal(config.MODEL, "a/first");
    assert.equal(config.COMPANION_FILE, path.join(dir, "chat.json.rpg.json"), "файлы лежат рядом с историей");
    assert.equal(config.MAX_REPLY_PARTS, 6);
    assert.equal(warnings.length, 1, "плохое значение названо, как в .env");

    const core = require("../../src/core");
    assert.equal(core.config, config);
    assert.equal(core.redact(`ошибка с ключом ${KEY}`), "ошибка с ключом ***");

    config.configure({ ...{ MEMORY_FILE: config.MEMORY_FILE }, OPENROUTER_MODEL: "b/second", LOG_LEVEL: "silent" });
    assert.equal(core.config.MODEL, "b/second", "действует без перезагрузки модулей");
    assert.equal(core.config.OPENROUTER_API_KEY, "");
    assert.equal(core.redact(KEY), "***", "прежний ключ остаётся скрытым");
  } finally {
    require("../../src/services/memory").closeMemory();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("ключ OpenRouter: причина отказа не повторяет сам ключ", () => {
  const { openRouterKeyProblem } = require("../../src/config");

  assert.equal(openRouterKeyProblem(KEY), null);
  for (const bad of ["", "your_key_here", "sk-or-v1-aaaa bbbb"]) {
    const problem = openRouterKeyProblem(bad);
    assert.ok(problem);
    assert.ok(!bad || !problem.includes(bad));
  }
});

test("сессия: без бота ядро работает на одного человека, бот подключает свою проверку", () => {
  const session = loadFresh("session");

  assert.equal(session.sessionProvided(), false);
  assert.doesNotThrow(() => session.checkContext());
  assert.equal(session.contextUserId(), null);
  assert.equal(session.isOwner("1"), false);
  assert.throws(() => session.provideSession({ checkContext() {} }), /SESSION_contextUserId/);

  require("../../src/services/auth");
  assert.equal(session.sessionProvided(), true, "auth подключается сам, как только загружен");
});

test("напоминания: планировщик не запускается без ответа, кому можно их получать", () => {
  const { startReminderScheduler } = require("../../src/companion/reminders");

  assert.throws(() => startReminderScheduler({ send: async () => {} }), /REMINDER_SCHEDULER_OPTIONS/);
});
