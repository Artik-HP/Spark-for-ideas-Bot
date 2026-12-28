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

test("текст файла: UTF-8 с обрезанной буквой, UTF-16 из PowerShell и Windows-1251 из Excel", async () => {
  const { decodeText } = await import("../../desktop/ui/text.mjs");
  const utf8 = Buffer.from("цена;товар");

  assert.equal(decodeText(new Uint8Array(utf8)), "цена;товар");
  assert.equal(decodeText(new Uint8Array(utf8.subarray(0, -1))), "цена;това");
  assert.equal(decodeText(new Uint8Array([0xFF, 0xFE, ...Buffer.from("цена", "utf16le")])), "цена");
  assert.equal(decodeText(new Uint8Array([0xFE, 0xFF, 0x04, 0x46])), "ц");
  assert.equal(decodeText(new Uint8Array([0xF6, 0xE5, 0xED, 0xE0, 0x3B])), "цена;");
});

test("горячая клавиша: обычное сочетание не отнимается у других программ", () => {
  const { SPEC } = require("../../desktop/main/settings");
  const takes = (combination) => SPEC.hotkey.parse(combination).ok;

  assert.deepEqual(["Ctrl+Alt+I", "Ctrl+Shift+Space", "Ctrl+F4", "Alt+Shift+F4", ""].map(takes), [true, true, true, true, true]);
  assert.deepEqual(["Ctrl+C", "Alt+F4", "Super+Space", "Shift+A", "Shift+F5", "F5"].map(takes), [false, false, false, false, false, false]);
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
  assert.deepEqual(parseCommand("/challenge мой ответ"), { action: "challenge", idea: "мой ответ" });
  assert.deepEqual(parseCommand("/spark кофе"), { open: "spark" });
  assert.match(parseCommand("/combine a1b2c3d4").text, /двух идей/);
});
