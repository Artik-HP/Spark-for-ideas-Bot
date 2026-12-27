const test = require("node:test");
const assert = require("node:assert/strict");
const { parseCommand } = require("../../desktop/main/commands");

test("ответ модели в окне: немного Markdown, а HTML остаётся текстом", async () => {
  const { parseInline, parseText } = await import("../../desktop/ui/text.mjs");

  assert.deepEqual(parseText("## Итог\nПервая\n- пункт\n\n<b>не жирный</b>\n```js\nconst a = '**';\n\nb\n```\nпосле"), [
    { type: "heading", parts: [{ type: "text", text: "Итог" }] },
    { type: "paragraph", lines: [[{ type: "text", text: "Первая" }], [{ type: "text", text: "• пункт" }]] },
    { type: "paragraph", lines: [[{ type: "text", text: "<b>не жирный</b>" }]] },
    { type: "code", text: "const a = '**';\n\nb" },
    { type: "paragraph", lines: [[{ type: "text", text: "после" }]] }
  ]);
  assert.deepEqual(parseInline("**Да:** /evolve a1b2c3d4 или `код`").map(({ type, text }) => [type, text]), [
    ["strong", "Да:"], ["text", " "], ["command", "/evolve a1b2c3d4"], ["text", " или "], ["code", "код"]
  ]);
  assert.deepEqual(parseText("```\nне закрыт").at(-1), { type: "code", text: "не закрыт" });
  assert.deepEqual(parseText(""), []);
});

test("команды бота в чате приложения", () => {
  assert.equal(parseCommand("обычный текст"), null);
  assert.equal(parseCommand("/ не команда"), null);
  assert.deepEqual(parseCommand("/idea кофейня\nво дворе"), { action: "idea", topic: "кофейня\nво дворе" });
  assert.deepEqual(parseCommand("/word android кофе"), { action: "word", platform: "android", word: "кофе" });
  assert.deepEqual(parseCommand("/project a1b2c3d4 тз"), { action: "work", kind: "project", id: "a1b2c3d4", part: "spec" });
  assert.deepEqual(parseCommand("/mvp a1b2c3d4"), { action: "work", kind: "project", id: "a1b2c3d4", part: "mvp" });
  assert.deepEqual(parseCommand("/ideas готово"), { open: "bank", query: "готово" });
  assert.deepEqual(parseCommand("/challenge"), { open: "challenge" });
  assert.match(parseCommand("/combine a1b2c3d4").text, /двух идей/);
});
